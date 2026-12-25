import type {Meta,StoryObj} from '@storybook/react-vite';
import {useState} from 'react';
import {expect,waitFor} from 'storybook/test';
import {FloatingHeader,useFloatingHeader} from './FloatingHeader';

export default {title:'Navigation/Floating header',component:FloatingHeader,parameters:{privacyExample:'*'}} satisfies Meta<typeof FloatingHeader>;

function ScheduleHeader() {
    const view=useFloatingHeader<HTMLDivElement>();
    return <>
        <FloatingHeader position={view.position}>Travelling months</FloatingHeader>
        <div ref={view.box} style={{width:360,overflowX:'auto'}}>
            <div ref={view.header} style={{width:780,height:35}}>Months</div>
            <div style={{width:780,height:400}}>Total 125.75 €</div>
        </div>
    </>;
}

export const ScrollAndDetach:StoryObj<typeof FloatingHeader>={
    render:()=>{
        const [visible,setVisible]=useState(true);
        return <><button onClick={()=>setVisible(false)}>Leave schedule</button>
            <div className="app-main" style={{position:'relative',width:360,height:220,maxHeight:220,padding:0,overflow:'auto'}}>
                <div style={{height:70}}/>
                {visible && <ScheduleHeader/>}
            </div>
        </>;
    },
    play:async({canvas,canvasElement,userEvent})=>{
        const scroll=canvasElement.querySelector<HTMLElement>('.app-main')!;
        scroll.scrollTop=190;
        scroll.dispatchEvent(new Event('scroll'));
        const copy=await canvas.findByText('Travelling months');
        await expect(copy.closest('.floating-head')).toHaveAttribute('aria-hidden','true');
        await expect(canvas.getByText('Total 125.75 €')).toBeVisible();
        await userEvent.click(canvas.getByRole('button',{name:'Leave schedule'}));
        scroll.dispatchEvent(new Event('scroll'));
        await waitFor(()=>expect(canvas.queryByText('Travelling months')).toBeNull());
    }
};
